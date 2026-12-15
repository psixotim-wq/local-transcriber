import { it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createProject, addRecordingToProject, removeRecordingFromProject, listProjects, renameProject } from './projects';
import { saveRecording, listRecordings } from './storage';

it('aborts a project-store upgrade that arrives after a blocked open has rejected', async () => {
  const request = {} as IDBOpenDBRequest;
  const createObjectStore = vi.fn();
  const abort = vi.fn();
  const open = vi.spyOn(indexedDB, 'open').mockReturnValue(request);
  const database = { objectStoreNames: { contains: () => false }, createObjectStore, close: vi.fn() } as unknown as IDBDatabase;
  try {
    const result = createProject('Blocked project');
    const assertion = expect(result).rejects.toThrow();
    request.onblocked!.call(request, new Event('blocked') as IDBVersionChangeEvent);
    await assertion;
    Object.defineProperty(request, 'result', { value: database });
    Object.defineProperty(request, 'transaction', { value: { abort } });
    request.onupgradeneeded!.call(request, new Event('upgradeneeded') as IDBVersionChangeEvent);
    expect(abort).toHaveBeenCalledOnce();
    expect(createObjectStore).not.toHaveBeenCalled();
  } finally { open.mockRestore(); }
});

it('renames a project without changing links and rejects empty names', async () => {
  const p = await createProject('Before');
  await addRecordingToProject(p.id, 'synthetic-link');
  await renameProject(p.id, '  After  ');
  expect((await listProjects()).find(x => x.id === p.id)).toMatchObject({ name: 'After', recordingIds: ['synthetic-link'] });
  await expect(renameProject(p.id, '  ')).rejects.toThrow();
  expect((await listProjects()).find(x => x.id === p.id)?.name).toBe('After');
  await expect(renameProject('missing-project', 'Name')).rejects.toThrow();
});

it('persists ordered unique links and removes a link without deleting its recording', async () => {
  await saveRecording({ id: 'project-test-recording', title: 'Synthetic', createdAt: 1, audio: new Blob(['test']), segments: [] });
  const project = await createProject('  Test project  ');
  await addRecordingToProject(project.id, 'project-test-recording');
  await addRecordingToProject(project.id, 'missing-id');
  await addRecordingToProject(project.id, 'project-test-recording');
  expect((await listProjects()).find(p => p.id === project.id)).toMatchObject({ name: 'Test project', recordingIds: ['project-test-recording', 'missing-id'] });
  await removeRecordingFromProject(project.id, 'project-test-recording');
  expect((await listProjects()).find(p => p.id === project.id)?.recordingIds).toEqual(['missing-id']);
  expect((await listRecordings()).some(r => r.id === 'project-test-recording')).toBe(true);
});
