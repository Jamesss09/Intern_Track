type SyncHandler = (userId: number) => Promise<void>;

let handler: SyncHandler | null = null;

/** Registered once by the sync worker, keeping mutation services cycle-free. */
export const setSyncHandler = (next: SyncHandler): void => {
  handler = next;
};

export const requestSync = (userId: number): void => {
  void handler?.(userId);
};
