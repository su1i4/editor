'use client';

import { useSyncExternalStore } from 'react';
import type { DocumentStore } from './store';

export { DocumentStore, op, type BatchOp, type HistoryEntry, type Loaded, type SaveState } from './store';

export const useDocument = (s: DocumentStore) => useSyncExternalStore(s.subscribe, s.getDocument, s.getDocument);
export const useSaveState = (s: DocumentStore) => useSyncExternalStore(s.subscribe, s.getSaveState, s.getSaveState);
export const usePast = (s: DocumentStore) => useSyncExternalStore(s.subscribe, s.getPast, s.getPast);
export const useFuture = (s: DocumentStore) => useSyncExternalStore(s.subscribe, s.getFuture, s.getFuture);
