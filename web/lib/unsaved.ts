// Which forms on the screen hold unsaved input. A module, so that the sidebar's
// sign-out can ask the same question as the page itself.
const dirty = new Set<string>();
const LEAVE = "Imate nesačuvane izmene. Da li želite da napustite stranicu?";

export function setUnsaved(section: string, isDirty: boolean) {
  if (isDirty) dirty.add(section);
  else dirty.delete(section);
}

export const hasUnsaved = () => dirty.size > 0;

// True when nothing would be lost, or the reader accepts losing it.
export const confirmLeave = () => !hasUnsaved() || window.confirm(LEAVE);
