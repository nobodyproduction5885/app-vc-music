import { createId, createTrack, getFreshRepositoryProject } from './model.js';
import { cleanStemName, naturalStemSort } from './timelineEditing.js';
import { sameValue, stableStringify } from './versionControl.js';

export function canReplaceStarterTracks(repository) {
  const original = getFreshRepositoryProject(repository);
  // Only the first durable initialization of a repository created here is
  // eligible. An edit followed by undo still advances revision; a reload or
  // restore loses creation provenance. Names are never evidence of ownership.
  if (!original || repository.revision !== 1 || !sameValue(repository.working, original)) return false;
  const commits = Object.values(repository.commits);
  if (commits.length !== 1 || Object.keys(repository.branches).length !== 1
    || repository.head !== 'main' || Object.keys(repository.releases).length !== 0) return false;
  const initial = commits[0];
  return repository.branches.main === initial.id && initial.branch === 'main'
    && initial.parents.length === 0 && sameValue(initial.snapshot, original);
}

export function planStemImport(repository) {
  return Object.freeze({
    repositoryId: repository.id,
    revision: repository.revision,
    fingerprint: stableStringify(repository),
    canReplace: canReplaceStarterTracks(repository),
    trackCount: repository.working.tracks.length,
  });
}

export function assertStemImportChoice(repository, plan, choice) {
  if (!['replace', 'append'].includes(choice)) throw new Error('Choose how to import the stems.');
  if (repository.id !== plan.repositoryId || repository.revision !== plan.revision
    || stableStringify(repository) !== plan.fingerprint) {
    throw new Error('The project changed while choosing or preparing stems. Import again to review the current tracks.');
  }
  if (choice === 'replace' && (!plan.canReplace || !canReplaceStarterTracks(repository))) {
    throw new Error('Existing tracks are protected. Keep them and append stems instead.');
  }
}

// Prepared sources keep their byte hashes. This function owns only working
// arrangement changes; it never writes Blobs, saved versions or variation tips.
export function applyStemImport(repository, prepared, plan, choice) {
  if (choice === 'cancel') return null;
  assertStemImportChoice(repository, plan, choice);
  if (!Array.isArray(prepared) || prepared.length === 0) throw new Error('Choose at least one stem.');
  const assets = { ...repository.working.assets };
  const tracks = naturalStemSort(prepared.map((source) => ({ ...source, name: source.file.name })))
    .map(({ file, hash, analysis }) => {
      if (!/^[a-f0-9]{64}$/.test(hash) || !Number.isFinite(analysis.duration) || analysis.duration <= 0) {
        throw new Error('A prepared stem has invalid source identity or duration.');
      }
      assets[hash] ??= {
        hash, name: file.name, type: file.type || 'audio/wav', size: file.size,
        duration: analysis.duration, peaks: analysis.peaks,
      };
      const track = createTrack(cleanStemName(file.name));
      track.clips.push({
        id: createId('clip'), assetHash: hash, name: cleanStemName(file.name), start: 0,
        offset: 0, duration: analysis.duration, gain: 1, fadeIn: 0, fadeOut: 0,
      });
      return track;
    });
  const project = repository.working;
  project.assets = assets;
  project.tracks = choice === 'replace' ? tracks : [...project.tracks, ...tracks];
  const last = tracks.at(-1);
  return { trackId: last.id, clipId: last.clips[0].id };
}
