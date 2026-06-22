/**
 * daily-lands.js — Circle of the Land Druid automation
 * For: Foundry VTT V12–V14, dnd5e system v5.x, 2024 rules
 *
 * After a Long Rest, prompts a Circle of the Land Druid to choose a land and
 * adjusts only the traits that change with that choice:
 *   1. Circle Spells — prepares the chosen land's spells (gated by DRUID level),
 *      unprepares the previous land's spells. Spell items persist on the sheet;
 *      we only flip preparation state. Missing spells are copied from the
 *      system/SRD spell compendium the first time they're needed.
 *   2. Nature's Ward (Druid level 10+) — Resistance to the land's damage type,
 *      applied as a module-owned Active Effect so we never disturb resistances
 *      granted by other sources.
 *
 * Everything we change is tagged with module flags so the next rest can cleanly
 * reverse exactly what we did — same lifecycle pattern as the eladrin module.
 */

const MODULE_ID = "daily-lands";

// ── Land definitions ──────────────────────────────────────────────────────────
// `resist` is the Nature's Ward damage type (dnd5e damage-type key).

const LANDS = {
    arid: {
        label: "Arid", icon: "🏜️", color: "#c8842a", resist: "fire",
        flavour: "Deserts, dunes, and sun-scorched badlands."
    },
    polar: {
        label: "Polar", icon: "❄️", color: "#5b9ebd", resist: "cold",
        flavour: "Glaciers, tundra, and frozen wastes."
    },
    temperate: {
        label: "Temperate", icon: "🌳", color: "#4a8c3f", resist: "lightning",
        flavour: "Forests, grasslands, and gentle hills."
    },
    tropical: {
        label: "Tropical", icon: "🌴", color: "#1aa179", resist: "poison",
        flavour: "Jungles, swamps, and humid coasts."
    }
};

// ── Circle Spells, keyed by land → minimum Druid level → spell identifiers ──────
// Identifiers are the dnd5e kebab-case `system.identifier` values (verified
// against the SRD spells24 pack).

const CIRCLE_SPELLS = {
    arid: {
        3: ["blur", "burning-hands", "fire-bolt"],
        5: ["fireball"],
        7: ["blight"],
        9: ["wall-of-stone"]
    },
    polar: {
        3: ["fog-cloud", "hold-person", "ray-of-frost"],
        5: ["sleet-storm"],
        7: ["ice-storm"],
        9: ["cone-of-cold"]
    },
    temperate: {
        3: ["misty-step", "shocking-grasp", "sleep"],
        5: ["lightning-bolt"],
        7: ["freedom-of-movement"],
        9: ["tree-stride"]
    },
    tropical: {
        3: ["acid-splash", "ray-of-sickness", "web"],
        5: ["stinking-cloud"],
        7: ["polymorph"],
        9: ["insect-plague"]
    }
};

// Display names for UI / chat (identifier → name).
const SPELL_NAMES = {
    "blur": "Blur", "burning-hands": "Burning Hands", "fire-bolt": "Fire Bolt",
    "fireball": "Fireball", "blight": "Blight", "wall-of-stone": "Wall of Stone",
    "fog-cloud": "Fog Cloud", "hold-person": "Hold Person", "ray-of-frost": "Ray of Frost",
    "sleet-storm": "Sleet Storm", "ice-storm": "Ice Storm", "cone-of-cold": "Cone of Cold",
    "misty-step": "Misty Step", "shocking-grasp": "Shocking Grasp", "sleep": "Sleep",
    "lightning-bolt": "Lightning Bolt", "freedom-of-movement": "Freedom of Movement",
    "tree-stride": "Tree Stride", "acid-splash": "Acid Splash", "ray-of-sickness": "Ray of Sickness",
    "web": "Web", "stinking-cloud": "Stinking Cloud", "polymorph": "Polymorph",
    "insect-plague": "Insect Plague"
};

const nameOf = id => SPELL_NAMES[id] ?? id;

// Spell level for each circle spell (identifier → level), used to sort/group the
// preview by level then alphabetically.
const SPELL_LEVELS = {
    "fire-bolt": 0, "ray-of-frost": 0, "shocking-grasp": 0, "acid-splash": 0,
    "burning-hands": 1, "fog-cloud": 1, "sleep": 1, "ray-of-sickness": 1,
    "blur": 2, "hold-person": 2, "misty-step": 2, "web": 2,
    "fireball": 3, "sleet-storm": 3, "lightning-bolt": 3, "stinking-cloud": 3,
    "blight": 4, "ice-storm": 4, "freedom-of-movement": 4, "polymorph": 4,
    "wall-of-stone": 5, "cone-of-cold": 5, "tree-stride": 5, "insect-plague": 5
};

const LEVEL_LABEL = { 0: "Cantrip", 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th" };

// ── Identification ──────────────────────────────────────────────────────────────

// Match the Circle of the Land subclass item. The identifier varies by source:
// SRD `subclasses` pack uses "circle-of-the-land"; the PHB module uses "land".
function detectSubclass(actor) {
    return actor.itemTypes.subclass?.find(s => {
        const id = s.system?.identifier;
        return id === "circle-of-the-land" || id === "land" || /circle of the land/i.test(s.name);
    });
}

// True for a configured (or auto-detectable) Circle of the Land Druid. Sets the
// flag lazily so actors imported with the subclass already present still work.
async function isLandDruid(actor) {
    if (actor?.type !== "character") return false;
    if (actor.getFlag(MODULE_ID, "isLandDruid") === true) return true;
    if (detectSubclass(actor)) {
        if (actor.isOwner) await actor.setFlag(MODULE_ID, "isLandDruid", true);
        return true;
    }
    return false;
}

// Druid CLASS level (multiclass-safe), not total character level.
function druidLevel(actor) {
    return actor.classes?.druid?.system?.levels
        ?? actor.itemTypes.class?.find(c => c.system?.identifier === "druid")?.system?.levels
        ?? 0;
}

// Flat list of spell identifiers granted for a land at a given Druid level.
function grantedIds(land, lvl) {
    const rows = CIRCLE_SPELLS[land] ?? {};
    return Object.entries(rows)
        .filter(([min]) => Number(min) <= lvl)
        .flatMap(([, ids]) => ids);
}

// Human-readable preview of a land's granted spells, grouped by spell level (ascending)
// and alphabetised within each group, e.g. "Cantrip — Shocking Grasp; 1st — Sleep; …".
function formatGranted(land, lvl) {
    const ids = grantedIds(land, lvl);
    if (!ids.length) return "—";
    const byLevel = {};
    for (const id of ids) (byLevel[SPELL_LEVELS[id] ?? 0] ??= []).push(nameOf(id));
    return Object.keys(byLevel)
        .map(Number)
        .sort((a, b) => a - b)
        .map(sl => `${LEVEL_LABEL[sl] ?? `${sl}th`} — ${byLevel[sl].sort().join(", ")}`)
        .join("; ");
}

// ── Spell compendium lookup ─────────────────────────────────────────────────────
// Find a spell document by system.identifier across all Item compendiums,
// preferring dnd5e (system + official module) packs over homebrew.

let _spellDocCache = new Map();

function orderedItemPacks() {
    const packs = game.packs.filter(p => p.metadata.type === "Item");
    const score = p => {
        const pkg = p.metadata.packageName ?? "";
        if (p.metadata.packageType === "system") return 0;
        if (pkg.startsWith("dnd-")) return 1;
        return 2;
    };
    return packs.sort((a, b) => score(a) - score(b));
}

async function findSpellDoc(identifier) {
    if (_spellDocCache.has(identifier)) return _spellDocCache.get(identifier);
    for (const pack of orderedItemPacks()) {
        let index;
        try {
            index = await pack.getIndex({ fields: ["type", "system.identifier"] });
        } catch (e) {
            continue;
        }
        const entry = index.find(e => e.type === "spell" && e.system?.identifier === identifier);
        if (entry) {
            const doc = await pack.getDocument(entry._id);
            _spellDocCache.set(identifier, doc);
            return doc;
        }
    }
    _spellDocCache.set(identifier, null);
    return null;
}

// ── Spell layer: snapshot & restore ─────────────────────────────────────────────
//
// A land selection is a reversible layer on top of whatever was already on the
// sheet. When we apply a land we set each granted spell to Always Prepared and
// record its EXACT prior state in the `applied` actor flag:
//
//   { land, spells: [ { identifier, itemId, created, prior } ] }
//
//   • created:true  → the spell was absent before; we added it. On revert: delete it.
//   • created:false → the spell already existed; prior = { mode, prepared } captured
//                     before we touched it. On revert: restore those fields.
//
// Restoring is driven entirely by this stored snapshot — never re-derived from the
// land tables — so it undoes exactly what was applied regardless of later level or
// table changes.

// dnd5e 5.1+ preparation schema: system.method (string; "spell" = prepared casting)
// and system.prepared (number: 0 unprepared, 1 prepared, 2 = Always Prepared).
// The legacy system.preparation.{mode,prepared} object is deprecated/removed.
const ALWAYS_PREPARED = {
    "system.method": "spell",
    "system.prepared": 2
};

// First owned spell item matching this dnd5e identifier, if any.
function findOwnedSpell(actor, identifier) {
    return (actor.itemTypes.spell ?? []).find(i => i.system?.identifier === identifier);
}

function snapshotPrep(item) {
    return {
        method: item.system?.method ?? "spell",
        prepared: item.system?.prepared ?? 0
    };
}

// Convert a stored prior snapshot into a restore update. Tolerates the legacy
// snapshot shape { mode, prepared:boolean } from before the 5.1 schema fix.
function normalizePrior(prior) {
    let { method, prepared, mode } = prior ?? {};
    if (method === undefined && mode !== undefined) {
        if (mode === "always") { method = "spell"; prepared = 2; }
        else method = (mode === "prepared") ? "spell" : mode;
    }
    return {
        "system.method": method ?? "spell",
        "system.prepared": Number(prepared) || 0
    };
}

// Remove the currently-applied land layer, restoring every touched spell to its
// captured prior state. Returns identifiers split into { removed, restored }.
async function revertAppliedLayer(actor) {
    const applied = actor.getFlag(MODULE_ID, "applied");
    if (!applied?.spells?.length) return { removed: [], restored: [] };

    const removed = [];
    const restored = [];
    const deleteIds = [];
    const updateOps = [];

    for (const entry of applied.spells) {
        const item = actor.items.get(entry.itemId);
        if (entry.created) {
            if (item) deleteIds.push(entry.itemId);   // we added it → take it back off
            removed.push(entry.identifier);
        } else if (item) {
            updateOps.push({ _id: entry.itemId, ...normalizePrior(entry.prior) });
            restored.push(entry.identifier);
        }
        // If the item is gone (player deleted it manually), there's nothing to undo.
    }

    if (updateOps.length) await actor.updateEmbeddedDocuments("Item", updateOps);
    if (deleteIds.length) await actor.deleteEmbeddedDocuments("Item", deleteIds);
    await actor.unsetFlag(MODULE_ID, "applied");
    return { removed, restored };
}

// Apply one granted spell as part of the new layer: set it Always Prepared, copying
// it from the compendium if absent. Returns the layer entry, or null on failure.
async function applySpell(actor, identifier) {
    const existing = findOwnedSpell(actor, identifier);
    if (existing) {
        const prior = snapshotPrep(existing);
        await actor.updateEmbeddedDocuments("Item", [{ _id: existing.id, ...ALWAYS_PREPARED }]);
        return { identifier, itemId: existing.id, created: false, prior };
    }

    const doc = await findSpellDoc(identifier);
    if (!doc) {
        ui.notifications.warn(`Daily Lands: couldn't find "${nameOf(identifier)}" in any spell compendium — skipped.`);
        return null;
    }
    const data = doc.toObject();
    delete data._id;
    if (data.system) delete data.system.preparation; // drop any legacy field
    foundry.utils.setProperty(data, "system.method", "spell");
    foundry.utils.setProperty(data, "system.prepared", 2);
    const [created] = await actor.createEmbeddedDocuments("Item", [data]);
    return { identifier, itemId: created.id, created: true, prior: null };
}

// ── Nature's Ward resistance (Druid level 10+), source-safe ─────────────────────

const NW_FLAG = "naturesWard";

async function applyNaturesWard(actor, land, lvl) {
    // Only ever touch OUR own flagged effect — this is the entire guarantee that
    // we never strip a resistance granted by another source.
    const ours = actor.effects.filter(e => e.getFlag(MODULE_ID, NW_FLAG));
    if (ours.length) await actor.deleteEmbeddedDocuments("ActiveEffect", ours.map(e => e.id));

    if (lvl < 10) return null;

    const dmg = LANDS[land].resist;
    await actor.createEmbeddedDocuments("ActiveEffect", [{
        name: `Nature's Ward — ${LANDS[land].label} (Daily Lands)`,
        img: "icons/svg/aura.svg",
        changes: [{
            key: "system.traits.dr.value",
            mode: CONST.ACTIVE_EFFECT_MODES.ADD,
            value: dmg,
            priority: 20
        }],
        flags: { [MODULE_ID]: { [NW_FLAG]: true, land } }
    }]);
    return dmg;
}

// ── Core: apply a land choice ───────────────────────────────────────────────────

async function applyLand(actor, newLand) {
    const lvl = druidLevel(actor);
    const oldLand = actor.getFlag(MODULE_ID, "applied")?.land ?? null;

    // 1. Peel off the previous land's layer, restoring every spell it touched to its
    //    captured prior state (absent spells get deleted; others revert their prep).
    const reverted = await revertAppliedLayer(actor);

    // 2. Apply the new land as a fresh layer, recording each spell's prior state.
    const granted = grantedIds(newLand, lvl);
    const spells = [];
    const prepared = [];
    for (const id of granted) {
        const entry = await applySpell(actor, id);
        if (entry) {
            spells.push(entry);
            prepared.push(id);
        }
    }
    await actor.setFlag(MODULE_ID, "applied", { land: newLand, spells });

    // 3. Nature's Ward resistance (10+).
    const resist = await applyNaturesWard(actor, newLand, lvl);

    return { lvl, oldLand, prepared, reverted, resist };
}

// ── UI ──────────────────────────────────────────────────────────────────────────

// Render the land choices as dnd5e2-themed radio rows (same idiom as the eladrin
// trance dialog: a `checkbox` label with the colored title and descriptive lines).
function renderLandRadios(actor, selectedLand) {
    const lvl = druidLevel(actor);
    return Object.entries(LANDS).map(([key, l]) => {
        const resistLine = lvl >= 10
            ? `<span style="display:block;">🛡️ Resistance: <strong>${l.resist}</strong></span>`
            : "";
        return `
    <label class="checkbox" style="display:flex;align-items:flex-start;gap:8px;padding:4px 0;">
      <input type="radio" name="land" value="${key}" ${key === selectedLand ? "checked" : ""}>
      <span style="line-height:1.4;">
        <span style="font-weight:bold;color:${l.color};white-space:nowrap;">${l.icon} ${l.label}</span>
        <span style="display:block;opacity:0.8;">${l.flavour}</span>
        <span style="display:block;font-style:italic;font-size:.95em;">Prepares: ${formatGranted(key, lvl)}</span>
        ${resistLine}
      </span>
    </label>`;
    }).join("");
}

async function postSummary(actor, land, result) {
    const l = LANDS[land];
    const prep = result.prepared.map(nameOf).join(", ") || "—";
    const resistLine = result.resist
        ? `<br><small>🛡️ Nature's Ward: Resistance to <strong>${result.resist}</strong>.</small>`
        : "";
    const priorCount = (result.reverted?.removed?.length ?? 0) + (result.reverted?.restored?.length ?? 0);
    const revertLine = result.oldLand && priorCount
        ? `<br><small>Reverted the previous ${LANDS[result.oldLand]?.label ?? result.oldLand} layer (${priorCount} spell${priorCount === 1 ? "" : "s"}).</small>`
        : "";
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor }),
        content: `
        <div style="border:2px solid ${l.color};border-radius:6px;padding:10px;background:#fafafa;">
          <strong>${l.icon} ${actor.name} — Circle of the ${l.label} Land</strong><br>
          <small>Prepared: ${prep}</small>${revertLine}${resistLine}
        </div>`
    });
}

// Compute a dialog position that avoids overlapping a companion module's dialog
// (notably eladrin-species, which also prompts on long rest). We can only place our
// own window; eladrin centers itself independently.
//  • Another themed dialog already open → sit just to its right.
//  • We open first but the actor is also a configured Eladrin → take the right half
//    so the centered Eladrin dialog lands to our left.
//  • Otherwise → centered (omit left/top).
function companionPosition(actor, width = 480, gap = 16) {
    const vw = window.innerWidth;
    const open = [...(foundry.applications.instances?.values() ?? [])]
        .filter(a => a?.rendered && a instanceof foundry.applications.api.DialogV2);

    if (open.length) {
        const ref = open.reduce((a, b) => (b.position.left ?? 0) >= (a.position.left ?? 0) ? b : a);
        let left = (ref.position.left ?? 0) + (ref.position.width ?? width) + gap;
        if (left + width > vw - 10) left = Math.max(10, (ref.position.left ?? 0) + 40); // cascade fallback
        return { width, left, top: ref.position.top };
    }

    const eladrinExpected = game.modules.get("eladrin-species")?.active
        && actor.getFlag("eladrin-species", "isEladrin") === true;
    if (eladrinExpected) {
        return { width, left: Math.min(Math.round(vw / 2) + gap, vw - width - 10), top: 120 };
    }

    return { width };
}

async function promptLand(actor) {
    const currentLand = actor.getFlag(MODULE_ID, "applied")?.land ?? null;
    const selectedLand = currentLand ?? Object.keys(LANDS)[0];
    const lvl = druidLevel(actor);

    const content = `
    <section class="flexcol" style="gap:10px;">
      <div class="note info">
        ${actor.name} attunes to the land around them after a long rest.
        Choose a land type; their Circle Spells${lvl >= 10 ? " and Nature's Ward" : ""}
        adjust to match.
      </div>
      <fieldset>
        <legend>Choose Your Land</legend>
        <div style="display:flex;flex-direction:column;gap:4px;">
          ${renderLandRadios(actor, selectedLand)}
        </div>
      </fieldset>
    </section>`;

    const result = await foundry.applications.api.DialogV2.wait({
        window: { title: `Circle of the Land — ${actor.name}` },
        classes: ["dnd5e2"],
        position: companionPosition(actor),
        content,
        buttons: [
            {
                action: "confirm",
                icon: "fas fa-leaf",
                label: "Attune to the Land",
                default: true,
                callback: (event, button) => new foundry.applications.ux.FormDataExtended(button.form).object
            },
            { action: "skip", label: "Skip" }
        ],
        rejectClose: false
    });

    if (!result || result === "skip") return;

    const land = result.land ?? selectedLand;
    const outcome = await applyLand(actor, land);
    await postSummary(actor, land, outcome);
}

// ── Hooks ─────────────────────────────────────────────────────────────────────

// DialogV2 force-adds the `dialog` class, which the dnd5e2 theme uses to trigger
// compact, title-hidden dialog styling. We want the full themed-app styling
// (visible title, gold legends, themed buttons) — so for any dialog we tag with
// dnd5e2, strip the `dialog` class after render. (Same approach as eladrin-species.)
Hooks.on("renderDialogV2", (app, element) => {
    if (!app.options.classes?.includes("dnd5e2")) return;
    element.classList.remove("dialog");
    const footer = element.querySelector("footer.form-footer");
    if (footer) footer.style.paddingTop = "0.75em";
});

// 1. Subclass added via the advancement manager → flag + first-time land prompt.
Hooks.on("createItem", async (item, options, userId) => {
    if (userId !== game.user.id) return;
    const actor = item.parent;
    if (!actor || actor.type !== "character") return;
    if (item.type !== "subclass") return;

    const id = item.system?.identifier;
    const isLand = id === "circle-of-the-land" || id === "land" || /circle of the land/i.test(item.name);
    if (!isLand) return;
    if (actor.getFlag(MODULE_ID, "isLandDruid") === true) return;

    await actor.setFlag(MODULE_ID, "isLandDruid", true);
    // Let the advancement manager UI finish closing before prompting.
    await new Promise(r => setTimeout(r, 300));
    await promptLand(actor);
});

// 2. Long rest → land-selection prompt.
Hooks.on("dnd5e.restCompleted", async (actor, data) => {
    if (!data?.longRest) return;
    if (!actor?.isOwner) return;
    if (!await isLandDruid(actor)) return;
    await promptLand(actor);
});
