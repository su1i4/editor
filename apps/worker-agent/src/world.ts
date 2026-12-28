import type { FileInfo, Outside, Part, Picture, World } from '@editor/agent';
import { searchMaterial, segmentsOf, type Embedder, type Query, type SegmentRow } from '@editor/ai-store';
import { CONSENT_VERSION, FONT_FAMILIES, loadDocument, readTranscript, SHOTS_VERSION, type AssetMeta, type Focus, type ProjectDoc, type Tick, type Transcript } from '@editor/schema';
import { assetPrefix, type Storage } from '@editor/storage';
import { createHash, randomUUID } from 'node:crypto';

export type RunRow = {
  id: string; thread_id: string; project_id: string; workspace_id: string; created_by: string; quality: 'fast' | 'careful'; recipe: string; brief: { text: string; focus: Focus };
  state: unknown; document: unknown; base_version: number; steps: number; attempts: number; versions: { jobs?: string[]; frames?: string[]; downSince?: string }; created_at: Date;
};
export type Queues = { speech: (id: string) => Promise<void>; shots: (id: string) => Promise<void>; frames: (id: string) => Promise<void> };
type Deps = { q: Query; storage: Storage; embedder: Embedder; queues: Queues };

/** Собирает для агента всё, что ему можно видеть: один проект и правила того, кто задал просьбу. */
export async function loadWorld(run: RunRow, d: Deps): Promise<{ world: World; waitFor: { jobs: string[]; frames: string[] } }> {
  const { q, storage } = d;
  const base = loadDocument(run.document);
  const byAsset = new Map(Object.values(base.mediaRefs).filter((r) => !r.matteOf).map((r) => [r.assetId, r.id]));
  const ids = [...byAsset.keys()].filter((i) => /^[0-9a-f-]{36}$/i.test(i));
  const [assets, transcripts, rows, steps, memory, messages, decisions, luts, presets, fonts] = await Promise.all([
    q<{ id: string; meta: AssetMeta | null; lufs: number | null }>(`SELECT a.id, a.meta, (SELECT (d.meta->>'lufs')::float8 FROM asset_derivatives d WHERE d.asset_id = a.id AND d.kind = 'sound') AS lufs FROM assets a WHERE a.id = ANY($1::uuid[]) AND a.workspace_id = $2 AND a.deleted_at IS NULL`, [ids, run.workspace_id]),
    q<{ asset_id: string; storage_key: string }>('SELECT t.asset_id, t.storage_key FROM transcripts t JOIN assets a ON a.id = t.asset_id AND a.workspace_id = $2 WHERE t.asset_id = ANY($1::uuid[])', [ids, run.workspace_id]),
    segmentsOf(q, run.project_id, ['phrase', 'shot', 'sound']),
    q<{ asset_id: string; step: string; version: number }>('SELECT asset_id, step, version FROM media_analysis WHERE asset_id = ANY($1::uuid[])', [ids]),
    q<{ text: string }>(`SELECT text FROM ai_memory WHERE workspace_id = $1 AND (scope = 'workspace' OR (scope = 'user' AND created_by = $2) OR project_id = $3) ORDER BY created_at LIMIT 150`, [run.workspace_id, run.created_by, run.project_id]),
    q<{ role: 'user' | 'assistant'; content: string }>('SELECT role, content FROM ai_messages WHERE thread_id = $1 AND run_id IS DISTINCT FROM $2 ORDER BY created_at DESC LIMIT 12', [run.thread_id, run.id]),
    q<{ asset_id: string; from: number; to: number; action: 'use' | 'drop'; reason: string; when: string }>(`SELECT asset_id, from_tick::float8 AS "from", to_tick::float8 AS "to", action, reason, to_char(created_at, 'DD.MM HH24:MI') AS when FROM ai_decisions WHERE project_id = $1 ORDER BY created_at DESC LIMIT 300`, [run.project_id]),
    q<{ id: string; name: string }>('SELECT id, name FROM luts WHERE workspace_id = $1 ORDER BY name LIMIT 200', [run.workspace_id]),
    q<{ id: string; name: string; effects: unknown[]; masks: unknown[] | null }>('SELECT * FROM effect_presets WHERE workspace_id = $1 AND (shared OR created_by = $2) ORDER BY name LIMIT 100', [run.workspace_id, run.created_by]),
    q<{ id: string; name: string }>('SELECT id, name FROM fonts WHERE workspace_id = $1 ORDER BY name LIMIT 100', [run.workspace_id]),
  ]);
  const words: Record<string, Transcript> = {};
  await Promise.all(transcripts.map(async (t) => { const ref = byAsset.get(t.asset_id); const file = ref && (await storage.bytes(t.storage_key)); if (file) words[ref] = readTranscript(JSON.parse(file.toString())); }));
  const part = (r: SegmentRow): Part[] => { const mediaRefId = byAsset.get(r.assetId); return mediaRefId ? [{ id: r.id, mediaRefId, kind: r.kind, from: r.from, to: r.to, text: r.text, quality: r.quality, meta: r.meta }] : []; };
  const done = (asset: string, step: string, version?: number) => steps.some((s) => s.asset_id === asset && s.step === step && (version === undefined || s.version === version));
  const files: FileInfo[] = assets.flatMap((a) => {
    const mediaRefId = byAsset.get(a.id)!;
    const v = a.meta?.video;
    return [{ mediaRefId, ...(v ? { width: v.width, height: v.height } : {}), lufs: a.lufs, speech: !!words[mediaRefId], shots: done(a.id, 'shots', SHOTS_VERSION), described: done(a.id, 'described'), ...(words[mediaRefId] ? { language: words[mediaRefId]!.language } : {}) }];
  });
  const waitFor = { jobs: [] as string[], frames: [] as string[] };
  const parts = rows.flatMap(part);
  const assetOf = (ref: string) => base.mediaRefs[ref]?.assetId;

  const pictures = async (list: [string, string][]): Promise<Picture[]> => (await Promise.all(list.map(async ([key, label]) => { const data = await storage.bytes(key); return data ? [{ label, mime: 'image/jpeg', data }] : []; }))).flat();

  const outside: Outside = {
    async search(query, kinds) { return (await searchMaterial(q, { projectId: run.project_id, query, vector: await d.embedder.query(query), kinds, limit: 15 })).flatMap(part); },
    async frames(ref, at) {
      const shots = parts.filter((p) => p.mediaRefId === ref && p.kind === 'shot' && p.meta.frames?.length);
      const wanted = new Map<string, string>();
      for (const t of at) {
        const s = shots.find((p) => p.from <= t && p.to > t) ?? shots.at(-1);
        if (!s) continue;
        const names = s.meta.frames!;
        const n = Math.min(names.length - 1, Math.max(0, Math.floor(((t - s.from) / Math.max(1, s.to - s.from)) * names.length)));
        wanted.set(names[n]!, `кадр плана ${sec(s.from)}–${sec(s.to)}`);
      }
      const prefix = assetPrefix(run.workspace_id, assetOf(ref)!);
      return pictures([...wanted].map(([name, label]) => [prefix + name, label]));
    },
    async timelineFrames(doc: ProjectDoc, sequenceId, at) {
      const text = JSON.stringify({ ...doc, sequences: { [sequenceId]: doc.sequences[sequenceId] }, sequenceOrder: [sequenceId] });
      const h = createHash('sha256').update(`${run.id}/${at.join()}/${text}`).digest('hex');
      const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
      const [old] = await q<{ status: string; keys: string[] | null }>('SELECT status, keys FROM ai_frames WHERE id = $1', [id]);
      if (old?.status === 'done') return pictures((old.keys ?? []).map((k, n) => [k, `таймлайн ${sec(at[n]!)}`]));
      if (old?.status === 'failed' || !(await q(`SELECT 1 FROM ai_services WHERE name = 'frames' AND seen_at > now() - interval '1 minute'`)).length) return [];
      await q('INSERT INTO ai_frames (id, run_id, sequence_id, document, ticks) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [id, run.id, sequenceId, JSON.stringify(doc), JSON.stringify(at)]);
      await d.queues.frames(id);
      waitFor.frames.push(id);
      return null;
    },
    async startJob(kind, refs) {
      const own = refs.map((r) => assetOf(r)!).filter((a) => assets.some((x) => x.id === a && x.meta && (kind === 'speech' ? x.meta.audio : true)));
      const missing = own.filter((a) => (kind === 'speech' ? !words[byAsset.get(a)!] : !done(a, 'shots', SHOTS_VERSION)));
      if (!missing.length) return 'done';
      const tried = run.versions.jobs ?? [];
      if (tried.length && (await q(`SELECT 1 FROM jobs WHERE id = ANY($1::uuid[]) AND ref_id = ANY($2::uuid[]) AND type = $3 AND status IN ('failed', 'canceled')`, [tried, missing, kind])).length) return 'failed';
      const scope = kind === 'speech' ? 'speech' : 'analysis';
      if (!(await q('SELECT 1 FROM ai_consents WHERE workspace_id = $1 AND user_id = $2 AND scope = $3 AND revoked_at IS NULL AND text_version = $4', [run.workspace_id, run.created_by, scope, CONSENT_VERSION])).length) return 'no_consent';
      if (!(await q(`SELECT 1 FROM ai_services WHERE name = $1 AND seen_at > now() - interval '1 minute' AND ($1 <> 'speech' OR 'own' = ANY(can))`, [kind])).length) return 'off';
      const input = kind === 'speech' ? { language: 'auto', provider: 'own', speakers: true } : { describe: false };
      for (const asset of missing) {
        const [job] = await q<{ id: string }>(`INSERT INTO jobs (id, type, workspace_id, ref_id, status, project_id, created_by, input) VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`, [randomUUID(), kind, run.workspace_id, asset, run.project_id, run.created_by, JSON.stringify(input)]);
        const id = job?.id ?? (await q<{ id: string }>(`SELECT id FROM jobs WHERE ref_id = $1 AND type = $2 AND status IN ('queued', 'running')`, [asset, kind]))[0]?.id;
        if (!id) continue;
        if (job) await d.queues[kind](id);
        waitFor.jobs.push(id);
      }
      return 'started';
    },
  };
  return {
    waitFor,
    world: {
      base, focus: { ...run.brief.focus, protect: run.brief.focus.protect ?? [], range: run.brief.focus.range ?? null }, text: run.brief.text, transcripts: words, parts, files, memory: memory.map((m) => m.text),
      history: messages.reverse().map((m) => ({ who: m.role, text: m.content })),
      decisions: decisions.flatMap((x) => { const mediaRefId = byAsset.get(x.asset_id); return mediaRefId ? [{ mediaRefId, from: x.from, to: x.to, action: x.action, reason: x.reason, when: x.when }] : []; }).reverse(),
      luts, presets: presets.map((p) => ({ id: p.id, name: p.name, effects: p.effects, masks: p.masks ?? [] })), fonts: [...fonts.map((f) => ({ id: `u:${f.id}`, name: f.name })), ...FONT_FAMILIES.map((f) => ({ id: `g:${f.id}`, name: f.name }))], outside,
    },
  };
}
const sec = (t: Tick) => `${(t / 240_000).toFixed(1)} с`;
