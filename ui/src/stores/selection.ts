/**
 * The session (and lap) the user is working on, shared by every tab: picked
 * in Data Management, watched in Telemetry, overlaid in Video Workspace.
 * Remembered between starts.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface SelectionState {
  csv: string | null;
  /** The lap to show; null: the session's best lap. */
  lapIdx: number | null;
  select: (csv: string | null, lapIdx?: number | null) => void;
  setLap: (lapIdx: number | null) => void;
}

export const useSelection = create<SelectionState>()(
  persist(
    set => ({
      csv: null,
      lapIdx: null,
      select: (csv, lapIdx = null) => set({ csv, lapIdx }),
      setLap: lapIdx => set({ lapIdx }),
    }),
    { name: 'openlap.selection', version: 1 },
  ),
);
