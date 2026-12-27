'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { useDocument } from '@/entities/document';
import type { EditorSession, EditorState } from './session';

const Context = createContext<EditorSession | null>(null);

export const EditorProvider = ({ session, children }: { session: EditorSession; children: ReactNode }) => (
  <Context.Provider value={session}>{children}</Context.Provider>
);
export function useEditor(): EditorSession {
  const s = useContext(Context);
  if (!s) throw new Error('useEditor вне редактора');
  return s;
}
export const useEditorState = <T,>(pick: (s: EditorState) => T): T => useStore(useEditor().ui, pick);
/** Текущая секвенция вместе с незаконченным перетаскиванием. */
export function useSequence() {
  const s = useEditor();
  const saved = useDocument(s.doc);
  const id = useEditorState((x) => x.sequenceId);
  const draft = useEditorState((x) => x.draft);
  const doc = draft ?? saved;
  return { doc, sequence: doc.sequences[id] ?? doc.sequences[doc.sequenceOrder[0]!]! };
}
