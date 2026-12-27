import { WorkspaceView } from '@/views/workspace';

export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  return <WorkspaceView workspaceId={(await params).workspaceId} />;
}
