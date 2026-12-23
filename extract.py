"""Reads reagents, reactions and synthesizer lists out of the DM code into data.json.

Run it again whenever chemistry changes:  python extract.py path/to/game
"""
import json
import re
import sys
from pathlib import Path

# the game's folder: first argument, or two folders up when this lives in tools/plumbing_designer
ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent / "data.json"
# GLOB.chemical_reactions_list_reactant_index, written down from a running game
ORDER = Path(__file__).resolve().parent / "order.json"

CONSTANTS = {
    "TRUE": 1, "FALSE": 0, "null": None, "NONE": 0,
    "SPECIFIC_HEAT_DEFAULT": 200, "SPECIFIC_HEAT_PLASMA": 500,
    "NO_OVERHEAT": 99999, "INFINITY": 1e30, "T0C": 273.15, "T20C": 293.15,
    "REACTION_CLEAR_INVERSE": 1, "REACTION_INSTANT": 2, "REACTION_HEAT_ARBITARY": 4,
    "REACTION_COMPETITIVE": 8, "REACTION_PH_VOL_CONSTANT": 16, "REACTION_REAL_TIME_SPLIT": 32,
}

REAGENT_VARS = {
    "name": "", "ph": 7, "specific_heat": 200, "color": "#000000", "creation_purity": 1,
    "purity": 1, "inverse_chem_val": 0.25, "inverse_chem": "/datum/reagent/inverse",
    "abstract_type": None,
}
REACTION_VARS = {
    "results": {}, "required_reagents": {}, "required_catalysts": {}, "required_container": None,
    "is_cold_recipe": 0, "required_temp": 100, "optimal_temp": 500, "overheat_temp": 900,
    "optimal_ph_min": 5, "optimal_ph_max": 9, "determin_ph_range": 4, "temp_exponent_factor": 2,
    "ph_exponent_factor": 2, "thermic_constant": 0, "H_ion_release": 0.01, "rate_up_lim": 30,
    "purity_min": 0.15, "reaction_flags": 0,
}
REACTION_PROCS = {"overheated", "overly_impure", "reaction_step", "on_reaction", "reaction_finish", "pre_reaction_other_checks"}


def strip_comments(text):
    out, i, quote = [], 0, None
    while i < len(text):
        c = text[i]
        if quote:
            if c == "\\":
                out.append(text[i:i + 2])
                i += 2
                continue
            if c == quote:
                quote = None
            elif c == "\n" and quote == "'":
                quote = None
            out.append(c)
        elif c in "\"'":
            quote = c
            out.append(c)
        elif text.startswith("//", i):
            while i < len(text) and text[i] != "\n":
                i += 1
            continue
        elif text.startswith("/*", i):
            depth, i = 1, i + 2
            while i < len(text) and depth:
                if text.startswith("/*", i):
                    depth, i = depth + 1, i + 2
                elif text.startswith("*/", i):
                    depth, i = depth - 1, i + 2
                else:
                    if text[i] == "\n":
                        out.append("\n")
                    i += 1
            continue
        else:
            out.append(c)
        i += 1
    return "".join(out)


def split_top(text):
    parts, depth, start, quoted = [], 0, 0, False
    for i, c in enumerate(text):
        if c == '"' and text[i - 1:i] != "\\":
            quoted = not quoted
        if quoted:
            continue
        depth += c in "(["
        depth -= c in ")]"
        if c == "," and not depth:
            parts.append(text[start:i])
            start = i + 1
    parts.append(text[start:])
    return [p.strip() for p in parts if p.strip()]


def evaluate(expr, defines):
    expr = re.sub(r"^list \(", "list(", expr.strip())
    if expr.startswith("list("):
        inner = expr[expr.index("(") + 1:expr.rindex(")")]
        result = {}
        for part in split_top(inner):
            key, _, value = part.partition("=")
            result[key.strip().rstrip("/")] = evaluate(value, defines) if value else 1
        return result
    if expr.startswith('"') and expr.endswith('"'):
        return re.sub(r"\\(improper|proper) ?", "", expr[1:-1])
    if expr.startswith("/"):
        return expr
    if expr in CONSTANTS:
        return CONSTANTS[expr]
    if expr in defines:
        return evaluate(defines[expr], defines)
    replaced = expr
    for _ in range(4):  # defines can point at other defines
        replaced = re.sub(r"[A-Za-z_]\w*", lambda m: str(CONSTANTS.get(m[0], defines.get(m[0], m[0]))), replaced)
    if re.fullmatch(r"[\d.eE+\-*/() |&<]+", replaced):
        return eval(replaced)
    raise ValueError(expr)


def collect():
    types, order, procs, defines = {}, [], {}, {}
    dme = (ROOT / "tgstation.dme").read_text(encoding="utf-8")
    files = [ROOT / p.replace("\\", "/") for p in re.findall(r'#include "([^"]+\.dm)"', dme)]
    texts = []
    for path in files:
        raw = path.read_text(encoding="utf-8", errors="replace")
        if path.parts[-2] == "__DEFINES" or "datum/reagent" in raw or "chemical_reaction" in raw:
            text = strip_comments(raw)
            texts.append((path, text))
            for name, value in re.findall(r"^#define (\w+)[ \t]+([^\n\\]+)$", text, re.M):
                defines.setdefault(name, value.strip())
    header = re.compile(r"^(/(?:datum/(?:reagent|chemical_reaction)|obj/machinery/plumbing/synthesizer)(?:/\w+)*)((?:/proc)?/\w+\()?(.*)$")
    for path, text in texts:
        lines = text.split("\n")
        i = 0
        while i < len(lines):
            match = header.match(lines[i].rstrip())
            i += 1
            if not match:
                continue
            type_path, proc, rest = match.groups()
            if "(" in lines[i - 1]:
                name = lines[i - 1].split("(")[0].rsplit("/", 1)
                owner = name[0].removesuffix("/proc")
                procs.setdefault(owner, set()).add(name[1])
                continue
            if rest.strip():
                continue
            if type_path not in types:
                types[type_path] = {"file": path.relative_to(ROOT).as_posix()}
                order.append(type_path)
            while i < len(lines) and (not lines[i].strip() or lines[i][0] in "\t "):
                line = lines[i]
                i += 1
                assign = re.match(r"^(?:\t| {4})(?:var/)?(?:static/)?(?:list/)?(?:datum/reagent/)?(?:obj/|atom/)?(\w+) = (.*)$", line) \
                    or re.match(r"^\tvar/(?:[\w/]+/)?(\w+) = (.*)$", line)
                if not assign:
                    continue
                key, value = assign.groups()
                while value.count("(") > value.count(")") and i < len(lines):
                    value += " " + lines[i].strip()
                    i += 1
                types[type_path][key] = value.strip()
    return types, order, procs, defines


def resolve(type_path, types, wanted, root, defines):
    chain, current = [], type_path
    while current.startswith(root):
        chain.append(current)
        current = current.rsplit("/", 1)[0]
    result = dict(wanted)
    for ancestor in reversed(chain):
        for key, value in types.get(ancestor, {}).items():
            if key not in wanted:
                continue
            if key == "abstract_type" and ancestor != type_path:
                continue
            try:
                result[key] = evaluate(value, defines)
            except ValueError:
                if key not in ("color", "name"):
                    print(f"skipped {ancestor}.{key} = {value}")
    return result


def main():
    types, order, procs, defines = collect()
    reagents = {}
    for path in order:
        if not path.startswith("/datum/reagent"):
            continue
        r = resolve(path, types, REAGENT_VARS, "/datum/reagent", defines)
        if r["abstract_type"] == path or not r["name"]:
            continue
        reagents[path] = {"name": r["name"], "ph": r["ph"], "heat": r["specific_heat"], "color": r["color"] or "#000000",
                          "purity": r["creation_purity"], "inv": r["inverse_chem"], "invVal": r["inverse_chem_val"]}

    reactions = []
    for path in order:
        if not path.startswith("/datum/chemical_reaction/") or "/randomized" in path:
            continue
        r = resolve(path, types, REACTION_VARS, "/datum/chemical_reaction", defines)
        if not r["required_reagents"] or r["required_container"]:
            continue  # these can not happen inside of plumbing machinery
        special, current = set(), path
        while current.startswith("/datum/chemical_reaction/"):
            special |= {f"{p}@{current.split('chemical_reaction/')[1]}" for p in procs.get(current, ()) if p in REACTION_PROCS}
            current = current.rsplit("/", 1)[0]
        reactions.append({
            "id": path.split("chemical_reaction/")[1], "file": types[path]["file"].rsplit("/", 1)[1],
            "out": r["results"] or {}, "in": r["required_reagents"], "cat": r["required_catalysts"] or {},
            "cold": r["is_cold_recipe"], "tMin": r["required_temp"], "tOpt": r["optimal_temp"], "tMax": r["overheat_temp"],
            "phMin": r["optimal_ph_min"], "phMax": r["optimal_ph_max"], "phRange": r["determin_ph_range"],
            "tExp": r["temp_exponent_factor"], "phExp": r["ph_exponent_factor"], "heat": r["thermic_constant"],
            "hIon": r["H_ion_release"], "rate": r["rate_up_lim"], "purityMin": r["purity_min"],
            "flags": r["reaction_flags"], "special": sorted(special),
        })

    used = {k for r in reactions for part in ("in", "out", "cat") for k in r[part]}
    synth = types["/obj/machinery/plumbing/synthesizer"]["default_reagents"]
    base = [p for p in evaluate(synth, defines)]
    missing = sorted(k for k in used | set(base) if k not in reagents)
    if missing:
        print("unknown reagents:", missing)
    keep = used | set(base)
    keep |= {reagents[k]["inv"] for k in keep if k in reagents and reagents[k]["inv"] in reagents}
    data = {"reagents": {k: v for k, v in reagents.items() if k in keep}, "reactions": reactions, "synth": base,
            "order": json.loads(ORDER.read_text(encoding="utf-8"))}
    short = lambda s: s.replace("/datum/reagent/", "")
    text = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    OUT.write_text(short(text), encoding="utf-8")
    print(len(data["reagents"]), "reagents,", len(reactions), "reactions,", len(base), "synthesizer chemicals")


if __name__ == "__main__":
    main()
