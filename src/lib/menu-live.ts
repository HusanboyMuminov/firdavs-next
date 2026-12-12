import { useEffect, useSyncExternalStore } from "react";
import { categories, dishById, dishes, dishesByCategory, type CategoryId, type Dish } from "@/data/menu";
import { mergeDish, type MenuEdit } from "@/data/menu-edits";
import { resetSearchIndex } from "./search";

/**
 * The admin's menu changes (GET /api/menu), applied in the browser on top of
 * the built-in menu: edited names, prices, descriptions and photos, added
 * dishes, and dishes switched off or deleted (hidden). The shared menu lists
 * are updated in place, so every screen shows the same menu; `version`
 * changes whenever they do. The pages themselves stay prerendered — the
 * changes appear right after loading.
 */

// The built-in menu as shipped, to start over from before each apply.
const original = new Map(dishes.map((d) => [d.id, { ...d }]));
const originalOrder = dishes.map((d) => d.id);
const originalByCategory = new Map([...dishesByCategory].map(([c, list]) => [c, list.map((d) => d.id)]));

let version = 0;
let appliedJson = "[]";
const listeners = new Set<() => void>();

export function applyMenuEdits(edits: MenuEdit[]) {
  const json = JSON.stringify(edits);
  if (json === appliedJson) return;
  appliedJson = json;
  const editById = new Map(edits.map((e) => [e.id, e]));

  // Built-in dishes: back to the original, then the edit (same objects, so references stay valid).
  const live = new Map<string, Dish>();
  for (const id of originalOrder) {
    const base = original.get(id)!;
    const target = (dishById.get(id) ?? base) as Dish & Record<string, unknown>;
    for (const key of Object.keys(target)) if (!(key in base)) delete target[key];
    Object.assign(target, base);
    const merged = mergeDish(base, editById.get(id));
    if (merged) live.set(id, Object.assign(target, merged));
  }
  const added = edits.filter((e) => e.custom).map((e) => mergeDish(undefined, e)).filter((d): d is Dish => d !== null);

  dishes.splice(0, dishes.length, ...originalOrder.filter((id) => live.has(id)).map((id) => live.get(id)!), ...added);
  dishById.clear();
  for (const d of dishes) dishById.set(d.id, d);
  for (const c of categories) {
    const list = (originalByCategory.get(c.id) ?? [])
      .filter((id) => {
        const d = live.get(id);
        // gone, or moved to another category by the admin (dishes listed here via `alsoIn` stay)
        return d && (d.category === c.id || original.get(id)!.category !== c.id);
      })
      .map((id) => live.get(id)!);
    for (const d of dishes) if (d.category === c.id && !list.includes(d)) list.push(d as Dish);
    dishesByCategory.set(c.id as CategoryId, list);
  }
  resetSearchIndex();
  version += 1;
  listeners.forEach((l) => l());
}

async function load() {
  try {
    const response = await fetch("/api/menu", { cache: "no-store" });
    if (response.ok) applyMenuEdits(((await response.json()) as { edits: MenuEdit[] }).edits);
  } catch {
    // offline: keep the menu as it is
  }
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** Loads the admin's changes (on start, when the app is back in view, and every minute) — returns the menu version. */
export function useLiveMenu(): number {
  useEffect(() => {
    void load();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = setInterval(onVisible, 60_000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return useSyncExternalStore(subscribe, () => version, () => 0);
}

/** Re-reads the changes now (e.g. right after an admin saved one). */
export const reloadMenu = load;

/** The built-in dishes as shipped (before any edit) — the admin's list starts from these. */
export const builtInDishes = (): Dish[] => originalOrder.map((id) => original.get(id)!);
