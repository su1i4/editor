import { EditorView } from '@/views/editor';
import { SignedIn } from '@/widgets/app-shell';

export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  return <SignedIn><EditorView projectId={(await params).projectId} /></SignedIn>;
}
