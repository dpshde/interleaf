let panelStylesPromise: Promise<unknown> | null = null;

/**
 * Lazily loads CSS for interactive modals, drawers, Raw `.leaf` workspace,
 * Omnibox, Spaces/Library, Sync, Share, Triage, and Note Engraver on first
 * user engagement or when a panel opens directly (deep links / callbacks).
 */
export function ensurePanelStyles(): Promise<unknown> {
  if (!panelStylesPromise) {
    panelStylesPromise = Promise.all([
      import("./styles-panels.css"),
      import("./engrave/engraver.css"),
    ]);
  }
  return panelStylesPromise;
}
